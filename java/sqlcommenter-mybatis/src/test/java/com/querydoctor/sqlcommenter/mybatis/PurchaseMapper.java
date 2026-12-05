package com.querydoctor.sqlcommenter.mybatis;

import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Options;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

/** Statements in PurchaseMapper.xml, plus one in an annotation. */
public interface PurchaseMapper {
  Purchase findById(long id);

  Customer findCustomer(long id);

  /** {@code statementType="STATEMENT"}: the SQL goes through {@code Statement.execute}. */
  int countFrom(@Param("table") String table);

  /** {@code statementType="CALLABLE"}: a JDBC escape call, through {@code prepareCall}. */
  String customerName(@Param("id") long id);

  @Insert("insert into sqlc_customer (name) values (#{name})")
  @Options(useGeneratedKeys = true, keyProperty = "id")
  int insertCustomer(Customer customer);

  @Insert("insert into sqlc_customer (id, name) values (default, #{name})")
  @Options(useGeneratedKeys = true, keyProperty = "id", keyColumn = "id")
  int insertCustomerReturningId(Customer customer);

  @Update("update sqlc_customer set name = #{name} where id = #{id}")
  int renameCustomer(@Param("id") long id, @Param("name") String name);

  @Insert("insert into sqlc_purchase (id, status, customer_id) values (#{id}, #{status}, 1)")
  int insertPurchase(@Param("id") long id, @Param("status") String status);

  @Select("select count(*) as purchases from sqlc_purchase")
  int countPurchases();

  @Select("select name as ends_in_semicolon from sqlc_customer where id = #{id};")
  String nameEndingInSemicolon(long id);

  @Select("select name as ends_in_comment from sqlc_customer where id = #{id} /* kept */")
  String nameEndingInComment(long id);
}
